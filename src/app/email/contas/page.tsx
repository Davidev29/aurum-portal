'use client'

import * as React from 'react'
import Link from 'next/link'
import { FlaskConical, Mail, Pencil, Plus, Star, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import type { EmailAccount } from '@shared/types'
import { errorMessage } from '@/lib/api'
import {
  EMAIL_PROVIDER_LABELS,
  emailErrorLabel,
  useEmailAccountRemove,
  useEmailAccountSetDefault,
  useEmailAccountTest,
  useEmailAccounts,
  useEmailPresets,
} from '@/lib/email-queries'
import { useSettings } from '@/lib/queries'
import { formatDateTime } from '@/lib/utils'
import { AppShell } from '@/components/app-shell'
import { PageHeader } from '@/components/page-header'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { AccountDialog } from '@/components/email/account-dialog'
import { AccountStatusBadge } from '@/components/email/email-badges'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button, buttonVariants } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { ScreenSkeleton } from '@/components/ui/primitives'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

export default function EmailAccountsPage() {
  const { data: settings, isLoading: settingsLoading } = useSettings()
  const moduleEnabled = settings?.emailModuleEnabled !== false
  const accountsQ = useEmailAccounts({ enabled: moduleEnabled })
  const presetsQ = useEmailPresets({ enabled: moduleEnabled })
  const test = useEmailAccountTest()
  const setDefault = useEmailAccountSetDefault()
  const remove = useEmailAccountRemove()

  const [dialogOpen, setDialogOpen] = React.useState(false)
  const [editing, setEditing] = React.useState<EmailAccount | null>(null)
  const [removing, setRemoving] = React.useState<EmailAccount | null>(null)

  const accounts = accountsQ.data ?? []
  const presets = presetsQ.data ?? []

  const openCreate = () => {
    setEditing(null)
    setDialogOpen(true)
  }

  const openEdit = (account: EmailAccount) => {
    setEditing(account)
    setDialogOpen(true)
  }

  const handleTest = (account: EmailAccount) => {
    test.mutate(account.id, {
      onSuccess: (result) => {
        if (result.ok) toast.success(`Conexão OK para ${account.label}.`)
        else
          toast.error(`Falha ao conectar ${account.label}.`, {
            description: [
              result.stage === 'imap' ? 'Recebimento (IMAP):' : null,
              emailErrorLabel(result.errorCode),
              result.smtpResponse ?? result.message,
            ]
              .filter(Boolean)
              .join(' '),
          })
      },
      onError: (error) => toast.error(errorMessage(error)),
    })
  }

  const handleSetDefault = (account: EmailAccount) => {
    setDefault.mutate(account.id, {
      onSuccess: () => toast.success(`${account.label} agora é a conta padrão.`),
      onError: (error) => toast.error(errorMessage(error)),
    })
  }

  const handleRemove = () => {
    if (!removing) return
    remove.mutate(removing.id, {
      onSuccess: () => {
        toast.success('Conta de e-mail removida.')
        setRemoving(null)
      },
      onError: (error) => toast.error(errorMessage(error)),
    })
  }

  return (
    <AppShell>
      <PageHeader
        title="Contas de e-mail"
        description="Caixas do escritório para receber e enviar mensagens."
        icon={<Mail className="h-5 w-5" />}
        actions={
          <>
            <Link href="/email" className={buttonVariants({ variant: 'secondary', size: 'sm' })}>
              Voltar à caixa
            </Link>
            <Button size="sm" onClick={openCreate} disabled={!moduleEnabled}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              Nova conta
            </Button>
          </>
        }
      />

      {settingsLoading ? (
        <ScreenSkeleton variant="table" />
      ) : !moduleEnabled ? (
        <Alert variant="info" title="Módulo de e-mail desativado">
          Reative o módulo em Configurações de e-mail para gerenciar contas.
        </Alert>
      ) : accountsQ.isLoading ? (
        <ScreenSkeleton variant="table" />
      ) : accountsQ.isError ? (
        <Alert
          variant="danger"
          title="Não foi possível carregar as contas"
          action={
            <Button size="sm" variant="secondary" onClick={() => void accountsQ.refetch()}>
              Tentar de novo
            </Button>
          }
        >
          {errorMessage(accountsQ.error)}
        </Alert>
      ) : !accounts.length ? (
        <EmptyState
          icon={<Mail className="h-6 w-6" />}
          title="Nenhuma conta conectada"
          description="Adicione uma caixa para receber mensagens e enviar documentos."
          action={
            <Button onClick={openCreate}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              Nova conta
            </Button>
          }
        />
      ) : (
        <div className="overflow-hidden rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] shadow-[var(--pv-shadow)]">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Conta</TableHead>
                <TableHead>Endereço</TableHead>
                <TableHead>Provedor</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Última sincronização</TableHead>
                <TableHead className="text-right">Ações</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {accounts.map((account) => {
                const providerLabel =
                  presets.find((preset) => preset.provider === account.provider)?.label ??
                  EMAIL_PROVIDER_LABELS[account.provider]
                return (
                  <TableRow key={account.id}>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <span className="font-medium">{account.label}</span>
                        {account.isDefault ? <Badge variant="default">Padrão</Badge> : null}
                        {account.receiveEnabled === false ? (
                          <Badge variant="secondary">Somente envio</Badge>
                        ) : null}
                      </div>
                      {account.displayName ? (
                        <div className="text-[11px] text-[var(--pv-faint)]">
                          {account.displayName}
                        </div>
                      ) : null}
                    </TableCell>
                    <TableCell className="text-xs">{account.emailAddress}</TableCell>
                    <TableCell className="text-xs">{providerLabel}</TableCell>
                    <TableCell>
                      <div className="space-y-1">
                        <AccountStatusBadge status={account.status} />
                        {account.lastError ? (
                          <p
                            className="max-w-[220px] truncate text-[11px] text-[var(--pv-danger)]"
                            title={account.lastError}
                          >
                            {account.lastError}
                          </p>
                        ) : null}
                      </div>
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-xs text-[var(--pv-muted)]">
                      {formatDateTime(account.lastSyncAt)}
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center justify-end gap-1">
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          onClick={() => handleTest(account)}
                          disabled={test.isPending}
                          aria-label={`Testar conexão de ${account.label}`}
                          title="Testar conexão"
                        >
                          <FlaskConical className="h-4 w-4" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          onClick={() => handleSetDefault(account)}
                          disabled={account.isDefault || setDefault.isPending}
                          aria-label={`Tornar ${account.label} a conta padrão`}
                          title="Tornar padrão"
                        >
                          <Star className="h-4 w-4" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          onClick={() => openEdit(account)}
                          aria-label={`Editar ${account.label}`}
                          title="Editar"
                        >
                          <Pencil className="h-4 w-4" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          onClick={() => setRemoving(account)}
                          aria-label={`Remover ${account.label}`}
                          title="Remover"
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </div>
      )}

      <AccountDialog
        open={dialogOpen}
        onOpenChange={(open) => {
          setDialogOpen(open)
          if (!open) setEditing(null)
        }}
        account={editing}
        presets={presets}
        hasDefaultAccount={accounts.some((account) => account.isDefault)}
      />

      <ConfirmDialog
        open={Boolean(removing)}
        onOpenChange={(open) => {
          if (!open) setRemoving(null)
        }}
        title="Remover conta de e-mail?"
        description={
          removing
            ? `A conta ${removing.label} (${removing.emailAddress}) será removida. As mensagens já armazenadas permanecem até a retenção configurada.`
            : ''
        }
        confirmLabel="Remover conta"
        busy={remove.isPending}
        onConfirm={handleRemove}
      />
    </AppShell>
  )
}
