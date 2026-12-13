'use client'

import * as React from 'react'
import { FlaskConical, Save } from 'lucide-react'
import { toast } from 'sonner'
import type { EmailAccount, EmailAuthKind, EmailProvider, EmailProviderPreset } from '@shared/types'
import { errorMessage } from '@/lib/api'
import {
  emailErrorLabel,
  isValidEmailAddress,
  useEmailAccountCreate,
  useEmailAccountTest,
  useEmailAccountUpdate,
  type EmailAccountInput,
} from '@/lib/email-queries'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Field, Input, Label } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'

const AUTH_KIND_LABELS: Record<EmailAuthKind, string> = {
  password: 'Senha',
  app_password: 'Senha de app',
  oauth2: 'OAuth2',
}

function preferredAuthKind(preset: EmailProviderPreset | undefined): EmailAuthKind {
  if (!preset) return 'password'
  if (preset.authKinds.includes('app_password')) return 'app_password'
  if (preset.authKinds.includes('password')) return 'password'
  return preset.authKinds[0] ?? 'password'
}

type FieldErrors = Partial<
  Record<'label' | 'emailAddress' | 'password' | 'smtpPort' | 'imapPort', string>
>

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
  const [fieldErrors, setFieldErrors] = React.useState<FieldErrors>({})
  const [testResult, setTestResult] = React.useState<{ ok: boolean; errorCode?: string } | null>(
    null,
  )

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
      setAuthKind((current) =>
        preset.authKinds.includes(current) ? current : preferredAuthKind(preset),
      )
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
    setPassword('')
    setFieldErrors({})
    setTestResult(null)
    // Inicializa apenas na abertura: refetch de contas não pode sobrescrever o formulário.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const preset = presets.find((item) => item.provider === provider)
  const authKinds = preset?.authKinds ?? ['password', 'app_password', 'oauth2']
  const busy = create.isPending || update.isPending

  const validate = (): EmailAccountInput | null => {
    const errors: FieldErrors = {}
    if (!label.trim()) errors.label = 'Informe um rótulo para identificar a conta.'
    if (!isValidEmailAddress(emailAddress)) errors.emailAddress = 'E-mail inválido.'
    if (!account && !password) errors.password = 'Informe a senha ou a senha de app.'
    const smtpPortNumber = smtpPort ? Number(smtpPort) : null
    if (
      smtpPort &&
      (!Number.isInteger(smtpPortNumber) ||
        Number(smtpPortNumber) < 1 ||
        Number(smtpPortNumber) > 65535)
    ) {
      errors.smtpPort = 'Porta entre 1 e 65535.'
    }
    const imapPortNumber = imapPort ? Number(imapPort) : null
    if (
      imapPort &&
      (!Number.isInteger(imapPortNumber) ||
        Number(imapPortNumber) < 1 ||
        Number(imapPortNumber) > 65535)
    ) {
      errors.imapPort = 'Porta entre 1 e 65535.'
    }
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
      isDefault,
    }
    if (password) payload.password = password
    return payload
  }

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const payload = validate()
    if (!payload) return
    const callbacks = {
      onSuccess: () => {
        toast.success(account ? 'Conta atualizada.' : 'Conta de e-mail criada.')
        onOpenChange(false)
      },
      onError: (error: unknown) => toast.error(errorMessage(error)),
    }
    if (account) update.mutate({ id: account.id, ...payload }, callbacks)
    else create.mutate(payload, callbacks)
  }

  const runTest = () => {
    if (!account) return
    test.mutate(account.id, {
      onSuccess: (result) => setTestResult(result),
      onError: (error) => toast.error(errorMessage(error)),
    })
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{account ? 'Editar conta de e-mail' : 'Nova conta de e-mail'}</DialogTitle>
          <DialogDescription>
            Hosts e portas vêm do preset do provedor e podem ser ajustados. A senha fica cifrada no
            cofre e nunca é exibida de volta.
          </DialogDescription>
        </DialogHeader>

        <form className="grid gap-4" onSubmit={submit} noValidate>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Provedor">
              <Select
                value={provider}
                onChange={(event) => {
                  const next = event.target.value as EmailProvider
                  setProvider(next)
                  setTestResult(null)
                  applyPreset(next, presets)
                }}
              >
                {presets.length ? (
                  presets.map((item) => (
                    <option key={item.provider} value={item.provider}>
                      {item.label}
                    </option>
                  ))
                ) : (
                  <option value="generic">Outro (SMTP/IMAP)</option>
                )}
              </Select>
            </Field>
            <Field label="Rótulo" required error={fieldErrors.label} hint="Ex.: Financeiro, Matriz">
              <Input
                value={label}
                onChange={(event) => setLabel(event.target.value)}
                maxLength={80}
              />
            </Field>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="E-mail" required error={fieldErrors.emailAddress}>
              <Input
                value={emailAddress}
                onChange={(event) => setEmailAddress(event.target.value)}
                placeholder="financeiro@escritorio.com.br"
                inputMode="email"
                autoComplete="off"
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

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Autenticação">
              <Select
                value={authKind}
                onChange={(event) => setAuthKind(event.target.value as EmailAuthKind)}
              >
                {authKinds.map((kind) => (
                  <option key={kind} value={kind}>
                    {AUTH_KIND_LABELS[kind]}
                  </option>
                ))}
              </Select>
            </Field>
            <Field
              label={account ? 'Nova senha (opcional)' : 'Senha / senha de app'}
              required={!account}
              error={fieldErrors.password}
              hint={
                account
                  ? 'Deixe em branco para manter a senha atual.'
                  : preset?.requiresAppPassword
                    ? 'Este provedor normalmente exige senha de app.'
                    : undefined
              }
            >
              <Input
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoComplete="new-password"
                placeholder={account ? '•••••••• (manter)' : ''}
              />
            </Field>
          </div>

          {authKind === 'oauth2' ? (
            <Alert variant="warning" title="OAuth2 ainda não conecta nesta versão">
              Use senha ou senha de app enquanto a autorização OAuth2 não estiver disponível.
            </Alert>
          ) : null}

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

          <fieldset className="space-y-3 rounded-[var(--pv-radius-control)] border border-[var(--pv-border)] p-3">
            <legend className="px-1 text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--pv-faint)]">
              Servidores
            </legend>
            <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_110px_auto] sm:items-end">
              <Field label="Host SMTP">
                <Input
                  value={smtpHost}
                  onChange={(event) => setSmtpHost(event.target.value)}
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
                  onChange={(event) => setSmtpPort(event.target.value)}
                />
              </Field>
              <div className="flex h-10 items-center gap-2">
                <Switch
                  checked={smtpSecure}
                  onCheckedChange={setSmtpSecure}
                  aria-label="SMTP seguro (TLS)"
                />
                <span className="text-xs text-[var(--pv-muted)]">TLS</span>
              </div>
            </div>
            <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_110px_auto] sm:items-end">
              <Field label="Host IMAP">
                <Input
                  value={imapHost}
                  onChange={(event) => setImapHost(event.target.value)}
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
                  onChange={(event) => setImapPort(event.target.value)}
                />
              </Field>
              <div className="flex h-10 items-center gap-2">
                <Switch
                  checked={imapSecure}
                  onCheckedChange={setImapSecure}
                  aria-label="IMAP seguro (TLS)"
                />
                <span className="text-xs text-[var(--pv-muted)]">TLS</span>
              </div>
            </div>
            <p className="text-[11px] leading-snug text-[var(--pv-faint)]">
              O teste de conexão usa os dados já salvos no servidor; salve antes de testar
              alterações.
            </p>
          </fieldset>

          {testResult ? (
            testResult.ok ? (
              <Alert variant="success" title="Conexão SMTP testada com sucesso">
                O servidor aceitou as credenciais desta conta.
              </Alert>
            ) : (
              <Alert variant="danger" title="Não foi possível conectar">
                {emailErrorLabel(testResult.errorCode)}
              </Alert>
            )
          ) : null}

          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              onClick={() => onOpenChange(false)}
              disabled={busy}
            >
              Cancelar
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={runTest}
              disabled={!account || test.isPending}
              title={
                account
                  ? 'Testar a conexão SMTP desta conta'
                  : 'Salve a conta primeiro para testar a conexão'
              }
            >
              <FlaskConical className="h-4 w-4" aria-hidden="true" />
              {test.isPending ? 'Testando…' : 'Testar conexão'}
            </Button>
            <Button type="submit" disabled={busy}>
              <Save className="h-4 w-4" aria-hidden="true" />
              {busy ? 'Salvando…' : 'Salvar'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
