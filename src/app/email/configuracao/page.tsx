'use client'

import * as React from 'react'
import Link from 'next/link'
import { useQueryClient } from '@tanstack/react-query'
import { Activity, Globe, Mail, RefreshCw, Save } from 'lucide-react'
import { toast } from 'sonner'
import type { AppSettings } from '@shared/types'
import { aurumBitPortal, errorMessage } from '@/lib/api'
import {
  useEmailAccounts,
  useEmailSyncStatus,
  useGoogleOAuthSetConfig,
  useGoogleOAuthStatus,
  useMicrosoftOAuthSetConfig,
  useMicrosoftOAuthStatus,
} from '@/lib/email-queries'
import { queryKeys, useSettings } from '@/lib/queries'
import { formatDateTime } from '@/lib/utils'
import { AppShell } from '@/components/app-shell'
import { PageHeader } from '@/components/page-header'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button, buttonVariants } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Field, Input, Label } from '@/components/ui/input'
import { ScreenSkeleton } from '@/components/ui/primitives'
import { Switch } from '@/components/ui/switch'

interface EmailSettingsDraft {
  emailModuleEnabled: boolean
  emailStoreSnippets: boolean
  emailMarkSeenOnServer: boolean
  emailSyncPollMinutes: string
  emailMaxAttachmentMb: string
  emailRetentionDays: string
  emailGoogleOAuthClientId: string
  emailMicrosoftOAuthClientId: string
}

function toDraft(settings: AppSettings): EmailSettingsDraft {
  return {
    emailModuleEnabled: settings.emailModuleEnabled,
    emailStoreSnippets: settings.emailStoreSnippets,
    emailMarkSeenOnServer: settings.emailMarkSeenOnServer,
    emailSyncPollMinutes: String(settings.emailSyncPollMinutes),
    emailMaxAttachmentMb: String(settings.emailMaxAttachmentMb),
    emailRetentionDays: String(settings.emailRetentionDays),
    emailGoogleOAuthClientId: settings.emailGoogleOAuthClientId ?? '',
    emailMicrosoftOAuthClientId: settings.emailMicrosoftOAuthClientId ?? '',
  }
}

function parseRange(value: string, min: number, max: number): number | null {
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) return null
  return parsed
}

function ToggleRow({
  id,
  label,
  description,
  checked,
  onChange,
}: {
  id: string
  label: string
  description?: string
  checked: boolean
  onChange: (checked: boolean) => void
}) {
  return (
    <div className="flex items-start justify-between gap-4 rounded-[var(--pv-radius-control)] border border-[var(--pv-border)] bg-[var(--pv-panel-2)]/40 px-3 py-2.5">
      <div className="min-w-0">
        <Label htmlFor={id}>{label}</Label>
        {description ? (
          <p className="mt-0.5 text-xs leading-snug text-[var(--pv-muted)]">{description}</p>
        ) : null}
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onChange} aria-label={label} />
    </div>
  )
}

export default function EmailSettingsPage() {
  const queryClient = useQueryClient()
  const { data: settings, isLoading, isError, error, refetch } = useSettings()
  const [draft, setDraft] = React.useState<EmailSettingsDraft | null>(null)
  const [saving, setSaving] = React.useState(false)
  const [formError, setFormError] = React.useState<string | null>(null)

  React.useEffect(() => {
    if (!settings) return
    setDraft((current) => current ?? toDraft(settings))
  }, [settings])

  const moduleEnabled = settings?.emailModuleEnabled !== false
  const accountsQ = useEmailAccounts({ enabled: moduleEnabled })
  const syncQ = useEmailSyncStatus({ enabled: moduleEnabled, refetchInterval: 30_000 })
  const googleOAuthStatusQ = useGoogleOAuthStatus({ enabled: moduleEnabled })
  const setGoogleConfig = useGoogleOAuthSetConfig()
  const microsoftOAuthStatusQ = useMicrosoftOAuthStatus({ enabled: moduleEnabled })
  const setMicrosoftConfig = useMicrosoftOAuthSetConfig()
  const [googleSecret, setGoogleSecret] = React.useState('')
  const [microsoftSecret, setMicrosoftSecret] = React.useState('')
  const sync = syncQ.data

  const update = <K extends keyof EmailSettingsDraft>(key: K, value: EmailSettingsDraft[K]) => {
    setDraft((current) => (current ? { ...current, [key]: value } : current))
  }

  const save = async () => {
    if (!draft) return
    const poll = parseRange(draft.emailSyncPollMinutes, 1, 60)
    const maxAttachment = parseRange(draft.emailMaxAttachmentMb, 1, 48)
    const retention = parseRange(draft.emailRetentionDays, 1, 3650)
    if (poll == null) {
      setFormError('O intervalo de sincronização deve ser um número inteiro entre 1 e 60 minutos.')
      return
    }
    if (maxAttachment == null) {
      setFormError('O limite de anexo deve ser um número inteiro entre 1 e 48 MB.')
      return
    }
    if (retention == null) {
      setFormError('A retenção deve ser um número inteiro entre 1 e 3650 dias.')
      return
    }
    setSaving(true)
    setFormError(null)
    try {
      const clientId = draft.emailGoogleOAuthClientId.trim()
      const currentId = settings?.emailGoogleOAuthClientId?.trim() ?? ''
      // Trocar o Client ID (inclusive apagar) deve reconciliar o segredo antigo
      // (o Google mostra o segredo apenas uma vez); sem Client ID não há segredo.
      if (clientId !== currentId || googleSecret.trim()) {
        await setGoogleConfig.mutateAsync({
          clientId,
          clientSecret: clientId ? googleSecret.trim() : '',
        })
        setGoogleSecret('')
      }
      const msClientId = draft.emailMicrosoftOAuthClientId.trim()
      const msCurrentId = settings?.emailMicrosoftOAuthClientId?.trim() ?? ''
      if (msClientId !== msCurrentId || microsoftSecret.trim()) {
        await setMicrosoftConfig.mutateAsync({
          clientId: msClientId,
          clientSecret: msClientId ? microsoftSecret.trim() : '',
        })
        setMicrosoftSecret('')
      }
      const updated = await aurumBitPortal().settings.set({
        emailModuleEnabled: draft.emailModuleEnabled,
        emailStoreSnippets: draft.emailStoreSnippets,
        emailMarkSeenOnServer: draft.emailMarkSeenOnServer,
        emailSyncPollMinutes: poll,
        emailMaxAttachmentMb: maxAttachment,
        emailRetentionDays: retention,
        emailGoogleOAuthClientId: clientId,
        emailMicrosoftOAuthClientId: msClientId,
      })
      queryClient.setQueryData(queryKeys.settings, updated)
      setDraft(toDraft(updated))
      toast.success('Configurações de e-mail salvas.')
    } catch (saveError) {
      setFormError(errorMessage(saveError))
      toast.error(errorMessage(saveError))
    } finally {
      setSaving(false)
    }
  }

  return (
    <AppShell>
      <PageHeader
        title="Configurações de e-mail"
        description="Comportamento do módulo, retenção e diagnóstico da sincronização."
        icon={<Mail className="h-5 w-5" />}
        actions={
          <Link href="/email" className={buttonVariants({ variant: 'secondary', size: 'sm' })}>
            Voltar à caixa
          </Link>
        }
      />

      {isLoading ? (
        <ScreenSkeleton variant="settings" />
      ) : isError ? (
        <Alert
          variant="danger"
          title="Não foi possível carregar as configurações"
          action={
            <Button size="sm" variant="secondary" onClick={() => void refetch()}>
              Tentar de novo
            </Button>
          }
        >
          {errorMessage(error)}
        </Alert>
      ) : draft ? (
        <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
          <div className="space-y-5">
            <Card>
              <CardHeader>
                <CardTitle>Preferências do módulo</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <ToggleRow
                  id="email-module-enabled"
                  label="Módulo de e-mail habilitado"
                  checked={draft.emailModuleEnabled}
                  onChange={(checked) => update('emailModuleEnabled', checked)}
                />
                <ToggleRow
                  id="email-store-snippets"
                  label="Guardar trechos das mensagens"
                  description="Guarda um resumo do corpo para busca; desligado, só metadados."
                  checked={draft.emailStoreSnippets}
                  onChange={(checked) => update('emailStoreSnippets', checked)}
                />
                <ToggleRow
                  id="email-mark-seen"
                  label="Marcar como lido no servidor"
                  description="Marca \\Seen na caixa original."
                  checked={draft.emailMarkSeenOnServer}
                  onChange={(checked) => update('emailMarkSeenOnServer', checked)}
                />

                <div className="grid gap-4 sm:grid-cols-2">
                  <Field
                    label="Intervalo de sincronização (min)"
                    hint="Minutos entre sincronizações (1 a 60)."
                  >
                    <Input
                      type="number"
                      min={1}
                      max={60}
                      value={draft.emailSyncPollMinutes}
                      onChange={(event) => update('emailSyncPollMinutes', event.target.value)}
                    />
                  </Field>
                  <Field label="Limite de anexo (MB)" hint="1 a 48 MB por anexo.">
                    <Input
                      type="number"
                      min={1}
                      max={48}
                      value={draft.emailMaxAttachmentMb}
                      onChange={(event) => update('emailMaxAttachmentMb', event.target.value)}
                    />
                  </Field>
                  <Field
                    label="Retenção (dias)"
                    hint="Dias até apagar corpo e anexos; envelope e auditoria ficam."
                    className="sm:col-span-2"
                  >
                    <Input
                      type="number"
                      min={1}
                      max={3650}
                      value={draft.emailRetentionDays}
                      onChange={(event) => update('emailRetentionDays', event.target.value)}
                    />
                  </Field>
                </div>

                {formError ? (
                  <Alert variant="danger" title="Revise os valores">
                    {formError}
                  </Alert>
                ) : null}

                <div className="flex justify-end">
                  <Button onClick={() => void save()} disabled={saving}>
                    <Save className="h-4 w-4" aria-hidden="true" />
                    {saving ? 'Salvando…' : 'Salvar configurações'}
                  </Button>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="flex-row items-center justify-between gap-2">
                <CardTitle className="flex items-center gap-2">
                  <Globe className="h-4 w-4 text-[var(--pv-accent)]" aria-hidden="true" />
                  Login com Google (OAuth2)
                </CardTitle>
                {googleOAuthStatusQ.data ? (
                  <Badge variant={googleOAuthStatusQ.data.configured ? 'success' : 'warning'}>
                    {googleOAuthStatusQ.data.configured ? 'Configurado' : 'Não configurado'}
                  </Badge>
                ) : null}
              </CardHeader>
              <CardContent className="space-y-3">
                <p className="text-xs leading-snug text-[var(--pv-muted)]">
                  Para contas Google que recusam a senha no SMTP (política de "acesso a apps menos
                  seguros" do Workspace), use o login com o Google. No Google Cloud Console: ative a
                  Gmail API, configure a tela de consentimento com o escopo{' '}
                  <code className="font-mono">https://mail.google.com/</code> e adicione os e-mails
                  dos operadores como usuários de teste se o app estiver em Testing; crie a
                  credencial do tipo <strong>App para computador (Desktop)</strong> — o loopback{' '}
                  <code className="font-mono">http://127.0.0.1:&lt;porta&gt;/oauth/callback</code> é
                  aceito automaticamente. Com uma credencial do tipo "Aplicativo Web" o URI precisa
                  ser cadastrado exatamente igual ao mostrado na tela de espera do login (o app
                  prefere uma porta estável). Cole o Client ID aqui; o segredo é{' '}
                  <strong>opcional</strong> em app Desktop (PKCE) e fica cifrado no cofre quando
                  informado. Depois conecte em Contas de e-mail → Entrar com o Google. Após
                  atualizar o aplicativo, reinicie-o para carregar o fluxo OAuth do Main. As
                  variáveis de ambiente <code className="font-mono">AURUMBIT_GOOGLE_CLIENT_ID</code>{' '}
                  e <code className="font-mono">AURUMBIT_GOOGLE_CLIENT_SECRET</code> têm prioridade
                  quando definidas.
                </p>
                {googleOAuthStatusQ.data?.clientIdSource === 'env' ? (
                  <Alert variant="warning" title="O Client ID efetivo vem do ambiente">
                    A variável <code className="font-mono">AURUMBIT_GOOGLE_CLIENT_ID</code> tem
                    prioridade sobre o campo abaixo. Se ela aponta para outro app OAuth, o valor
                    digitado é ignorado e o login pode falhar com{' '}
                    <code className="font-mono">redirect_uri_mismatch</code>.
                  </Alert>
                ) : null}
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field
                    label="Client ID"
                    hint="Identificador público do app (…apps.googleusercontent.com)."
                  >
                    <Input
                      value={draft.emailGoogleOAuthClientId}
                      onChange={(event) => update('emailGoogleOAuthClientId', event.target.value)}
                      placeholder="123456789012-abc…apps.googleusercontent.com"
                      autoComplete="off"
                    />
                  </Field>
                  <Field
                    label="Client secret"
                    hint={
                      googleOAuthStatusQ.data?.secretConfigured
                        ? 'Segredo salvo no cofre — deixe vazio para manter; troque o Client ID para apagar o antigo.'
                        : 'Opcional em app Desktop (PKCE). Cifrado no cofre; nunca é exibido de volta.'
                    }
                  >
                    <Input
                      type="password"
                      value={googleSecret}
                      onChange={(event) => setGoogleSecret(event.target.value)}
                      autoComplete="new-password"
                      placeholder={
                        googleOAuthStatusQ.data?.secretConfigured ? '•••••••• (manter)' : ''
                      }
                    />
                  </Field>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="flex-row items-center justify-between gap-2">
                <CardTitle className="flex items-center gap-2">
                  <Globe className="h-4 w-4 text-[var(--pv-accent)]" aria-hidden="true" />
                  Login com Microsoft (OAuth2/Graph)
                </CardTitle>
                {microsoftOAuthStatusQ.data ? (
                  <Badge variant={microsoftOAuthStatusQ.data.configured ? 'success' : 'warning'}>
                    {microsoftOAuthStatusQ.data.configured ? 'Configurado' : 'Não configurado'}
                  </Badge>
                ) : null}
              </CardHeader>
              <CardContent className="space-y-3">
                <p className="text-xs leading-snug text-[var(--pv-muted)]">
                  Para Microsoft 365 e Outlook.com, o envio e a leitura usam o Microsoft Graph (o
                  SMTP AUTH é desativado pela Microsoft). Registre um app no Entra ID
                  (portal.azure.com): contas pessoais e organizacionais, tipo{' '}
                  <strong>“Aplicativo móvel e desktop”</strong>, redirecionamento{' '}
                  <code className="font-mono">http://127.0.0.1</code> (loopback), permissões
                  delegadas <code className="font-mono">Mail.Read</code> e{' '}
                  <code className="font-mono">Mail.Send</code> com consentimento do administrador.
                  Cole o Client ID aqui; o segredo é opcional em cliente público (PKCE). As
                  variáveis <code className="font-mono">AURUMBIT_MICROSOFT_CLIENT_ID</code> e{' '}
                  <code className="font-mono">AURUMBIT_MICROSOFT_CLIENT_SECRET</code> têm
                  prioridade.
                </p>
                {microsoftOAuthStatusQ.data?.clientIdSource === 'env' ? (
                  <Alert variant="warning" title="O Client ID efetivo vem do ambiente">
                    A variável <code className="font-mono">AURUMBIT_MICROSOFT_CLIENT_ID</code> tem
                    prioridade sobre o campo abaixo; o valor digitado é ignorado enquanto ela
                    existir.
                  </Alert>
                ) : null}
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field
                    label="Client ID"
                    hint="Application (client) ID do app registration no Entra ID."
                  >
                    <Input
                      value={draft.emailMicrosoftOAuthClientId}
                      onChange={(event) =>
                        update('emailMicrosoftOAuthClientId', event.target.value)
                      }
                      placeholder="00000000-0000-0000-0000-000000000000"
                      autoComplete="off"
                    />
                  </Field>
                  <Field
                    label="Client secret"
                    hint={
                      microsoftOAuthStatusQ.data?.secretConfigured
                        ? 'Segredo salvo no cofre — deixe vazio para manter; troque o Client ID para apagar o antigo.'
                        : 'Opcional em cliente público (PKCE). Cifrado no cofre; nunca é exibido de volta.'
                    }
                  >
                    <Input
                      type="password"
                      value={microsoftSecret}
                      onChange={(event) => setMicrosoftSecret(event.target.value)}
                      autoComplete="new-password"
                      placeholder={
                        microsoftOAuthStatusQ.data?.secretConfigured ? '•••••••• (manter)' : ''
                      }
                    />
                  </Field>
                </div>
              </CardContent>
            </Card>
          </div>

          <Card className="h-fit">
            <CardHeader className="flex-row items-center justify-between gap-2">
              <CardTitle className="flex items-center gap-2">
                <Activity className="h-4 w-4 text-[var(--pv-accent)]" aria-hidden="true" />
                Diagnóstico
              </CardTitle>
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={() => {
                  void syncQ.refetch()
                  void accountsQ.refetch()
                }}
                aria-label="Atualizar diagnóstico"
                title="Atualizar diagnóstico"
              >
                <RefreshCw className={syncQ.isFetching ? 'h-4 w-4 animate-spin' : 'h-4 w-4'} />
              </Button>
            </CardHeader>
            <CardContent>
              <dl className="space-y-2.5 text-sm">
                <div className="flex items-center justify-between gap-3">
                  <dt className="text-[var(--pv-muted)]">Módulo</dt>
                  <dd>
                    <Badge variant={moduleEnabled ? 'success' : 'outline'}>
                      {moduleEnabled ? 'Ativo' : 'Desativado'}
                    </Badge>
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <dt className="text-[var(--pv-muted)]">Contas configuradas</dt>
                  <dd className="font-semibold tabular-nums">
                    {accountsQ.isLoading
                      ? '…'
                      : accountsQ.isError
                        ? '—'
                        : (accountsQ.data?.length ?? 0)}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <dt className="text-[var(--pv-muted)]">Sincronização</dt>
                  <dd>
                    {syncQ.isError ? (
                      <Badge variant="secondary">Indisponível</Badge>
                    ) : sync?.running ? (
                      <Badge variant="info">Executando</Badge>
                    ) : sync?.lastError ? (
                      <Badge variant="warning">Com erro</Badge>
                    ) : (
                      <Badge variant="success">Ociosa</Badge>
                    )}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <dt className="text-[var(--pv-muted)]">Última execução</dt>
                  <dd className="text-xs tabular-nums">{formatDateTime(sync?.lastRunAt)}</dd>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <dt className="text-[var(--pv-muted)]">Envios pendentes</dt>
                  <dd className="font-semibold tabular-nums">{sync?.pendingOutbox ?? '—'}</dd>
                </div>
              </dl>
              {syncQ.isError ? (
                <p className="mt-3 text-xs text-[var(--pv-danger)]" role="alert">
                  {errorMessage(syncQ.error)}
                </p>
              ) : sync?.lastError ? (
                <p className="mt-3 text-xs text-[var(--pv-warning)]" role="status">
                  {sync.lastError}
                </p>
              ) : null}
              <p className="mt-4 text-[11px] leading-snug text-[var(--pv-faint)]">
                Alterações só valem depois de salvar; o diagnóstico reflete o worker em execução.
              </p>
            </CardContent>
          </Card>
        </div>
      ) : null}
    </AppShell>
  )
}
